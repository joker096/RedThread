package com.vow.app.ui.screens.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.ui.theme.VowColors

@Composable
fun OnboardingBioScreen(
    onNext: () -> Unit
) {
    var bio by remember { mutableStateOf("") }

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Top,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = "Step 5 of 8",
            fontSize = 14.sp,
            color = VowColors.OnSurfaceVariant
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))

        Text(
            text = "Tell us about yourself",
            fontSize = 28.sp,
            fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
            color = VowColors.OnBackground,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))

        Text(
            text = "Write a short bio to help others get to know you",
            fontSize = 16.sp,
            color = VowColors.OnSurfaceVariant,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(32.dp))

        OutlinedTextField(
            value = bio,
            onValueChange = { bio = it },
            label = { Text("About Me") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text, imeAction = ImeAction.Done),
            maxLines = 5,
            modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp),
            colors = TextFieldDefaults.outlinedTextFieldColors(
                focusedBorderColor = VowColors.Primary,
                unfocusedBorderColor = VowColors.Outline
            )
        )

        Text(
            text = "${bio.length}/500",
            fontSize = 12.sp,
            color = VowColors.OnSurfaceMuted,
            modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp).align(Alignment.End)
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.weight(1f))

        Button(
            onClick = { onNext() },
            modifier = Modifier.fillMaxWidth(),
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = VowColors.Primary)
        ) {
            Text("Continue", fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnPrimary)
        }
    }
}