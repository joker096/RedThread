package com.vow.app.ui.screens.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.R
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowTypography

@Composable
fun WelcomeScreen(
    onGetStarted: () -> Unit
) {
    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = "Vow",
            fontSize = 48.sp,
            fontWeight = FontWeight.Bold,
            color = VowColors.Primary
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(16.dp))

        Text(
            text = "Serious relationships and family",
            fontSize = 18.sp,
            color = VowColors.OnSurfaceVariant,
            textAlign = TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(48.dp))

        Button(
            onClick = onGetStarted,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp),
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                containerColor = VowColors.Primary
            )
        ) {
            Text(
                text = "Get Started",
                fontSize = 16.sp,
                fontWeight = FontWeight.Medium,
                color = VowColors.OnPrimary
            )
        }
    }
}