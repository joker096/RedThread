package com.vow.app.ui.screens.discover

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.data.model.User
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowShapes
import coil.compose.AsyncImage

@Composable
fun DiscoverScreen(
    onProfileClick: (String) -> Unit,
    onLike: (String, com.vow.app.data.model.LikeType) -> Unit,
    onPass: (String) -> Unit
) {
    // Mock users for now
    val users = remember { mutableStateOf<List<User>>(getMockUsers()) }

    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Top
    ) {
        // Top bar
        Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Discover", fontSize = 24.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
            Icon(androidx.compose.material.icons.Icons.Default.FilterList, "", tint = VowColors.OnSurface, modifier = Modifier.size(24.dp))
        }

        // User cards
        androidx.compose.foundation.lazy.LazyColumn(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp)
        ) {
            items(users.value) { user ->
                UserCard(
                    user = user,
                    onClick = { onProfileClick(user.id) },
                    onLike = { type -> onLike(user.id, type) },
                    onPass = { onPass(user.id) }
                )
            }
        }
    }
}

@Composable
fun UserCard(
    user: User,
    onClick: () -> Unit,
    onLike: (com.vow.app.data.model.LikeType) -> Unit,
    onPass: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = VowShapes.large,
        colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface),
        onClick = onClick
    ) {
        Box(modifier = Modifier.fillMaxWidth()) {
            // Photo
            AsyncImage(
                model = user.getMainPhotoUrl() ?: "",
                contentDescription = user.name,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(400.dp)
                    .clip(VowShapes.large),
                contentScale = androidx.compose.foundation.layout.ContentScale.Crop
            )

            // Gradient overlay
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(400.dp)
                    .background(
                        brush = androidx.compose.ui.graphics.Brush.verticalGradient(
                            colors = listOf(Color.Transparent, VowColors.Scrim)
                        )
                    )
                    .clip(VowShapes.large)
            )

            // User info
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(400.dp)
                    .padding(16.dp),
                contentAlignment = Alignment.BottomStart
            ) {
                Column {
                    Row(
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(
                            text = "${user.name}, ${user.getAge()}",
                            fontSize = 28.sp,
                            fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
                            color = VowColors.OnPrimary
                        )
                        if (user.isVerified) {
                            Icon(
                                imageVector = androidx.compose.material.icons.Icons.Default.Verified,
                                contentDescription = "Verified",
                                tint = VowColors.VerifiedBlue,
                                modifier = Modifier.size(24.dp)
                            )
                        }
                    }
                    if (user.distanceKm != null) {
                        Text(
                            text = "${user.distanceKm} km away",
                            fontSize = 14.sp,
                            color = VowColors.OnPrimary
                        )
                    }
                }
            }
        }
    }

    // Action buttons
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, top = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Button(
            onClick = { onPass() },
            modifier = Modifier.weight(1f),
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                containerColor = VowColors.SurfaceVariant,
                contentColor = VowColors.OnSurface
            ),
            shape = VowShapes.full
        ) {
            Icon(androidx.compose.material.icons.Icons.Default.Close, "Pass", tint = VowColors.PassGray, modifier = Modifier.size(24.dp))
        }

        Button(
            onClick = { onLike(com.vow.app.data.model.LikeType.SUPER_LIKE) },
            modifier = Modifier.size(56.dp),
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                containerColor = VowColors.SuperLikeBlue,
                contentColor = VowColors.OnPrimary
            ),
            shape = VowShapes.circle
        ) {
            Icon(androidx.compose.material.icons.Icons.Default.Star, "Super Like", modifier = Modifier.size(24.dp))
        }

        Button(
            onClick = { onLike(com.vow.app.data.model.LikeType.LIKE) },
            modifier = Modifier.weight(1f),
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                containerColor = VowColors.Primary,
                contentColor = VowColors.OnPrimary
            ),
            shape = VowShapes.full
        ) {
            Icon(androidx.compose.material.icons.Icons.Default.Favorite, "Like", tint = VowColors.OnPrimary, modifier = Modifier.size(24.dp))
        }
    }
}

fun getMockUsers(): List<User> {
    return listOf(
        User(
            id = "1",
            email = "sarah@example.com",
            name = "Sarah",
            gender = com.vow.app.data.model.Gender.FEMALE,
            birthDate = "1995-05-15",
            lookingFor = com.vow.app.data.model.LookingFor.MEN,
            bio = "Love hiking, photography, and trying new restaurants. Looking for someone to share adventures with!",
            photos = listOf(
                com.vow.app.data.model.Photo("1", "https://picsum.photos/seed/sarah1/400/600", null, true, false, "approved", 0),
                com.vow.app.data.model.Photo("2", "https://picsum.photos/seed/sarah2/400/600", null, false, false, "approved", 1)
            ),
            interests = listOf("Travel", "Photography", "Hiking", "Cooking"),
            values = listOf("Honesty", "Adventure", "Kindness"),
            familyGoals = com.vow.app.data.model.FamilyGoals.MARRIAGE,
            wantChildren = com.vow.app.data.model.WantChildren.MAYBE,
            relationshipType = com.vow.app.data.model.RelationshipType.SERIOUS,
            location = com.vow.app.data.model.Location(40.7128, -74.0060, "New York", "USA"),
            distanceKm = 5,
            isVerified = true,
            isPremium = true,
            isOnline = true,
            lastActive = null,
            matchPercentage = 92,
            createdAt = "2024-01-15T10:00:00Z",
            updatedAt = "2024-01-15T10:00:00Z"
        ),
        User(
            id = "2",
            email = "emma@example.com",
            name = "Emma",
            gender = com.vow.app.data.model.Gender.FEMALE,
            birthDate = "1993-08-22",
            lookingFor = com.vow.app.data.model.LookingFor.MEN,
            bio = "Teacher who loves reading, yoga, and weekend getaways. Family-oriented and looking for something serious.",
            photos = listOf(
                com.vow.app.data.model.Photo("3", "https://picsum.photos/seed/emma1/400/600", null, true, false, "approved", 0)
            ),
            interests = listOf("Reading", "Yoga", "Travel", "Art"),
            values = listOf("Family", "Growth", "Compassion"),
            familyGoals = com.vow.app.data.model.FamilyGoals.MARRIAGE,
            wantChildren = com.vow.app.data.model.WantChildren.YES,
            relationshipType = com.vow.app.data.model.RelationshipType.MARRIAGE,
            location = com.vow.app.data.model.Location(40.7128, -74.0060, "New York", "USA"),
            distanceKm = 12,
            isVerified = false,
            isPremium = false,
            isOnline = true,
            lastActive = null,
            matchPercentage = 87,
            createdAt = "2024-01-10T10:00:00Z",
            updatedAt = "2024-01-10T10:00:00Z"
        ),
        User(
            id = "3",
            email = "lisa@example.com",
            name = "Lisa",
            gender = com.vow.app.data.model.Gender.FEMALE,
            birthDate = "1996-11-30",
            lookingFor = com.vow.app.data.model.LookingFor.MEN,
            bio = "Software engineer by day, musician by night. Love exploring the city and finding hidden gems.",
            photos = listOf(
                com.vow.app.data.model.Photo("4", "https://picsum.photos/seed/lisa1/400/600", null, true, false, "approved", 0),
                com.vow.app.data.model.Photo("5", "https://picsum.photos/seed/lisa2/400/600", null, false, false, "approved", 1)
            ),
            interests = listOf("Music", "Technology", "Gaming", "Hiking"),
            values = listOf("Creativity", "Independence", "Learning"),
            familyGoals = com.vow.app.data.model.FamilyGoals.SERIOUS,
            wantChildren = com.vow.app.data.model.WantChildren.NOT_SURE,
            relationshipType = com.vow.app.data.model.RelationshipType.SERIOUS,
            location = com.vow.app.data.model.Location(40.7128, -74.0060, "New York", "USA"),
            distanceKm = 3,
            isVerified = true,
            isPremium = false,
            isOnline = false,
            lastActive = "2 hours ago",
            matchPercentage = 78,
            createdAt = "2024-01-20T10:00:00Z",
            updatedAt = "2024-01-20T10:00:00Z"
        )
    )
}